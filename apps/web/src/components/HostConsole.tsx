'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import Divider from '@mui/material/Divider';
import AudioFileIcon from '@mui/icons-material/AudioFile';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Container from '@mui/material/Container';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Slider from '@mui/material/Slider';
import { Stack } from './ui';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import CampaignIcon from '@mui/icons-material/Campaign';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import LaptopIcon from '@mui/icons-material/Laptop';
import MicIcon from '@mui/icons-material/Mic';
import MovieIcon from '@mui/icons-material/Movie';
import SettingsIcon from '@mui/icons-material/Settings';
import ScreenShareIcon from '@mui/icons-material/ScreenShare';
import SpeedIcon from '@mui/icons-material/Speed';
import StopScreenShareIcon from '@mui/icons-material/StopScreenShare';
import TuneIcon from '@mui/icons-material/Tune';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import PeopleIcon from '@mui/icons-material/People';
import { DELAY_LOW_MS, DELAY_MAX_MS, DELAY_MIN_MS, DELAY_STABLE_MS, DELAY_DEFAULT_MS } from '@syncwave/shared';
import { AdminStreamer, NoAudioError, type SourceKind, type StreamerStats } from '@/lib/audio/admin-streamer';
import { attachBeepResponder } from '@/lib/calibration';
import { checkHostSupport, type HostSupport } from '@/lib/capabilities';
import { useServerUrls } from '@/lib/config';
import { clearAdminKey, getAdminKey, getDeviceId, getDeviceName, saveAdminKey } from '@/lib/identity';
import { RoomClient, exposeDebug, parseNetSim } from '@/lib/room-client';
import { CalibrationCard } from './CalibrationCard';
import { FileSourceCard } from './FileSourceCard';
import { DeviceSourceCard } from './DeviceSourceCard';
import { DeviceList } from './DeviceList';
import { Bars, Logo, SectionTitle, connLabel, useClientState } from './common';
import { MovieScreen } from './MovieScreen';
import { NudgeSlider } from './NudgeSlider';
import { ShareCard } from './ShareCard';

export function HostConsole({ code }: { code: string }) {
  const urls = useServerUrls();
  const router = useRouter();
  const [client, setClient] = useState<RoomClient | null>(null);
  const [noKey, setNoKey] = useState(false);
  const [support, setSupport] = useState<HostSupport | null>(null);
  const streamer = useRef<AdminStreamer | null>(null);
  const clientRef = useRef<RoomClient | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [stats, setStats] = useState<StreamerStats | null>(null);
  const [videoTrack, setVideoTrack] = useState<MediaStreamTrack | null>(null);
  const [startError, setStartError] = useState('');
  const [starting, setStarting] = useState(false);
  const [delay, setDelay] = useState(DELAY_DEFAULT_MS);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [transferTo, setTransferTo] = useState<string | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const s = useClientState(client);

  useEffect(() => setSupport(checkHostSupport()), []);

  // ---- connect as admin
  useEffect(() => {
    const key = getAdminKey(code);
    if (!key) {
      setNoKey(true);
      return;
    }
    const c = new RoomClient({
      code,
      role: 'admin',
      deviceId: getDeviceId('admin'),
      name: getDeviceName('admin'),
      wsUrl: urls.ws,
      adminKey: key,
      netsim: parseNetSim(window.location.search),
      onJoined: (cl) => {
        // after a reconnect, tell the relay the (still running) capture is live again
        const st = streamer.current;
        if (st?.active) cl.send({ t: 'stream', active: true, streamId: st.id, sampleRate: 48000, channels: 2 });
      },
    });
    attachBeepResponder(c);
    exposeDebug(c);
    clientRef.current = c;
    setClient(c);
    c.connect();
    return () => {
      streamer.current?.stop();
      streamer.current = null;
      c.disconnect();
      clientRef.current = null;
      setClient(null);
      setStreaming(false);
      setVideoTrack(null);
    };
  }, [code, urls.ws]);

  const selfId = s?.you?.deviceId;
  const self = s?.devices.find((d) => d.id === selfId);
  const listeners = useMemo(() => s?.devices.filter((d) => d.role === 'listener') ?? [], [s?.devices]);
  const onlineListeners = listeners.filter((d) => d.status !== 'offline').length;
  const allMuted = listeners.length > 0 && listeners.filter((d) => d.status !== 'offline').every((d) => d.muted);

  // keep the local delay slider in sync with the server value
  useEffect(() => {
    if (s?.room) setDelay(s.room.delayMs);
  }, [s?.room?.delayMs]);

  // admin handed over → leave the console
  useEffect(() => {
    if (s?.demoted) {
      clearAdminKey(code);
      streamer.current?.stop();
      router.replace(`/room/${code}`);
    }
  }, [s?.demoted, code, router]);

  const announce = useCallback((active: boolean, id: number) => {
    clientRef.current?.send({ t: 'stream', active, streamId: id, sampleRate: 48000, channels: 2 });
  }, []);

  const startStream = async (kind: SourceKind, element?: HTMLMediaElement, deviceId?: string): Promise<boolean> => {
    const c = clientRef.current;
    if (!c) return false;
    setStartError('');
    setStarting(true);
    try {
      await c.startAudio(); // user gesture: also starts this laptop's own synced playback
      streamer.current?.stop();
      const st = new AdminStreamer({
        serverNow: () => c.serverNow,
        onPacket: (p) => c.sendBinary(p),
        onPcm: (t, ch, sr) => c.player.pushPcm(t, ch, sr),
        onStats: setStats,
        onEnded: () => {
          setStreaming(false);
          setVideoTrack(null);
          announce(false, 0);
        },
      });
      streamer.current = st;
      const id = await st.start(kind, element, deviceId);
      announce(true, id);
      setStreaming(true);
      setVideoTrack(st.videoTrack);
      return true;
    } catch (e) {
      streamer.current = null;
      if (e instanceof NoAudioError) {
        setStartError(
          'No audio was shared. In the picker, choose a Chrome Tab and tick “Also share tab audio” (on Windows you can also share the entire screen with “Also share system audio”).',
        );
      } else if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) {
        setStartError('Sharing was cancelled. Click “Share a tab” again and pick what to share.');
      } else {
        setStartError(e instanceof Error ? e.message : 'Could not start sharing.');
      }
      return false;
    } finally {
      setStarting(false);
    }
  };

  const stopStream = () => {
    const st = streamer.current;
    st?.stop();
    streamer.current = null;
    setStreaming(false);
    setVideoTrack(null);
    setStats(null);
    announce(false, 0);
  };

  const setRoomDelay = (ms: number) => {
    setDelay(ms);
    clientRef.current?.send({ t: 'setDelay', delayMs: ms });
  };

  const send = (m: Parameters<RoomClient['send']>[0]) => clientRef.current?.send(m);

  // ------------------------------------------------------------------ guards
  if (noKey) {
    return (
      <Container maxWidth="sm" sx={{ py: 8 }}>
        <Stack spacing={2}>
          <Logo />
          <Alert severity="warning">
            This browser doesn’t hold the admin key for room <b>{code}</b>. Admin keys are stored only in the browser that created the room.
          </Alert>
          <Button variant="contained" href={`/room/${code}`}>
            Join as a listener instead
          </Button>
          <Button href="/">Start a new room</Button>
        </Stack>
      </Container>
    );
  }
  if (!s || !client) return null;

  if (s.fatal) {
    return (
      <Container maxWidth="sm" sx={{ py: 8 }}>
        <Stack spacing={2}>
          <Logo />
          <Alert severity="error">
            {s.fatal.code === 'not_found'
              ? 'This room no longer exists.'
              : s.fatal.code === 'bad_key'
                ? 'The stored admin key is no longer valid for this room (it may have been handed to someone else).'
                : s.fatal.message}
          </Alert>
          {s.fatal.code === 'bad_key' && (
            <Button
              onClick={() => {
                clearAdminKey(code);
                location.href = '/';
              }}
            >
              Forget key
            </Button>
          )}
          <Button variant="contained" href="/">
            Start a new room
          </Button>
        </Stack>
      </Container>
    );
  }

  if (s.newAdminKey) {
    saveAdminKey(code, s.newAdminKey);
    location.reload();
  }

  const conn = connLabel(s);
  const room = s.room;

  return (
    <>
      <AppBar position="sticky" color="transparent" elevation={0} sx={{ backdropFilter: 'blur(12px)', borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar sx={{ maxWidth: 1280, width: '100%', mx: 'auto', gap: 1.5 }}>
          <Logo />
          <Chip label={code} sx={{ fontWeight: 800, letterSpacing: '0.18em' }} />
          <Box sx={{ flex: 1 }} />
          <Chip size="small" color={conn.color} label={conn.label} />
          <Button size="small" color="error" onClick={() => setConfirmEnd(true)}>
            End room
          </Button>
        </Toolbar>
      </AppBar>

      <Container maxWidth="xl" sx={{ py: 3 }}>
        {support && !support.ok && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            {support.reasons.map((r) => (
              <div key={r}>{r}</div>
            ))}
          </Alert>
        )}

        <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', lg: '360px minmax(0,1fr)' }, alignItems: 'start' }}>
          {/* ------------------------------------------------ left column */}
          <Stack spacing={2.5}>
            <Card>
              <CardContent>
                <ShareCard code={code} listeners={onlineListeners} />
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <SectionTitle icon={<SettingsIcon color="primary" />} title="Room settings" />
                <Stack spacing={1.5}>
                  <FormControlLabel
                    control={<Switch checked={!!room?.requireApproval} onChange={(e) => send({ t: 'setRoom', requireApproval: e.target.checked })} />}
                    label="Approve each new device"
                  />
                  <Stack direction="row" spacing={1} alignItems="center">
                    <TextField
                      size="small"
                      label={room?.hasPin ? 'PIN is set' : 'Room PIN'}
                      placeholder="4–8 digits"
                      value={pinDraft}
                      onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                      sx={{ flex: 1 }}
                    />
                    <Button
                      size="small"
                      variant="outlined"
                      disabled={pinDraft.length < 4}
                      onClick={() => {
                        send({ t: 'setRoom', pin: pinDraft });
                        setPinDraft('');
                      }}
                    >
                      Set
                    </Button>
                    {room?.hasPin && (
                      <Button size="small" color="inherit" onClick={() => send({ t: 'setRoom', pin: null })}>
                        Remove
                      </Button>
                    )}
                  </Stack>
                </Stack>
              </CardContent>
            </Card>
          </Stack>

          {/* ----------------------------------------------- right column */}
          <Stack spacing={2.5}>
            <Card>
              <CardContent>
                <SectionTitle
                  icon={<GraphicEqIcon color="primary" />}
                  title="Audio source"
                  action={streaming ? <Chip size="small" color="success" label="LIVE" /> : <Chip size="small" label="Not sharing" variant="outlined" />}
                />
                <Stack spacing={2}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
                    <Bars active={streaming} size={48} />
                    <Box sx={{ flex: 1 }}>
                      <Typography variant="body1" sx={{ fontWeight: 650 }}>
                        {streaming ? 'Sharing audio to the room' : 'Share your laptop’s audio'}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {streaming && stats
                          ? `${stats.kbps} kbps · ${stats.packetsPerSec} pkt/s · Opus 128 kbps stereo`
                          : 'Pick a Chrome tab (YouTube, a movie site, a local video) and tick “Also share tab audio”.'}
                      </Typography>
                    </Box>
                    {streaming ? (
                      <Button variant="outlined" color="error" startIcon={<StopScreenShareIcon />} onClick={stopStream}>
                        Stop sharing
                      </Button>
                    ) : (
                      <Button
                        variant="contained"
                        size="large"
                        startIcon={<ScreenShareIcon />}
                        disabled={!support?.ok || starting || !s.joined}
                        onClick={() => startStream('display')}
                      >
                        Share a tab
                      </Button>
                    )}
                  </Stack>
                  {startError && <Alert severity="error">{startError}</Alert>}
                  {!streaming && (
                    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                      <Typography variant="caption" color="text.secondary">
                        Testing?
                      </Typography>
                      <Button size="small" onClick={() => startStream('tone')} disabled={!support?.ok || starting || !s.joined}>
                        Play test beeps instead
                      </Button>
                      <Typography variant="caption" color="text.secondary">
                        (a beep every second — record all phones with one mic to measure sync)
                      </Typography>
                    </Stack>
                  )}
                  {support?.fileOk && (
                    <>
                      <Divider />
                      <SectionTitle icon={<AudioFileIcon color="primary" />} title="Capture an input device" />
                      <DeviceSourceCard
                        disabled={starting || !s.joined}
                        streaming={streaming}
                        platform={support.platform}
                        onStart={(id) => startStream('input', undefined, id)}
                      />
                      <Divider />
                      <SectionTitle icon={<AudioFileIcon color="primary" />} title="Stream a file" />
                      <FileSourceCard
                        disabled={starting || !s.joined}
                        starting={starting}
                        streaming={streaming}
                        onStart={(el) => startStream('file', el)}
                      />
                    </>
                  )}
                  {support?.platform === 'mac' && (
                    <Typography variant="caption" color="text.secondary">
                      Mac: browsers can only share a tab’s audio. Windows can also share the entire system sound.
                    </Typography>
                  )}
                </Stack>
              </CardContent>
            </Card>

            <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
              <Card>
                <CardContent>
                  <SectionTitle icon={<SpeedIcon color="primary" />} title="Delay buffer" />
                  <Stack spacing={1.5}>
                    <Typography variant="body2" color="text.secondary">
                      Everyone hears the audio this long after it plays at the source. Lower = quicker but more stutters on weak Wi-Fi.
                    </Typography>
                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      <Chip label={`Low · ${DELAY_LOW_MS} ms`} color={delay === DELAY_LOW_MS ? 'primary' : 'default'} onClick={() => setRoomDelay(DELAY_LOW_MS)} />
                      <Chip label={`Balanced · ${DELAY_DEFAULT_MS} ms`} color={delay === DELAY_DEFAULT_MS ? 'primary' : 'default'} onClick={() => setRoomDelay(DELAY_DEFAULT_MS)} />
                      <Chip label={`Stable · ${DELAY_STABLE_MS} ms`} color={delay === DELAY_STABLE_MS ? 'primary' : 'default'} onClick={() => setRoomDelay(DELAY_STABLE_MS)} />
                    </Stack>
                    <Box>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>
                        {delay} ms
                      </Typography>
                      <Slider
                        min={DELAY_MIN_MS}
                        max={DELAY_MAX_MS}
                        step={10}
                        value={delay}
                        onChange={(_, v) => setDelay(v as number)}
                        onChangeCommitted={(_, v) => setRoomDelay(v as number)}
                      />
                    </Box>
                  </Stack>
                </CardContent>
              </Card>

              <Card>
                <CardContent>
                  <SectionTitle icon={<CampaignIcon color="primary" />} title="Mute controls" />
                  <Stack spacing={2}>
                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      <Button
                        variant={allMuted ? 'contained' : 'outlined'}
                        color={allMuted ? 'error' : 'primary'}
                        startIcon={allMuted ? <VolumeUpIcon /> : <VolumeOffIcon />}
                        onClick={() => send({ t: 'muteAll', muted: !allMuted })}
                        disabled={listeners.length === 0}
                      >
                        {allMuted ? 'Unmute everyone' : 'Mute everyone else'}
                      </Button>
                      <Button
                        variant={self?.muted ? 'contained' : 'outlined'}
                        color={self?.muted ? 'error' : 'primary'}
                        startIcon={<LaptopIcon />}
                        onClick={() => selfId && send({ t: 'mute', deviceId: selfId, muted: !self?.muted })}
                        disabled={!selfId}
                      >
                        {self?.muted ? 'Unmute this laptop' : 'Mute this laptop'}
                      </Button>
                    </Stack>
                    {self && (
                      <NudgeSlider
                        label="This laptop's timing"
                        hint="Align the laptop speaker/headphones with the phones."
                        value={self.offsetMs}
                        onChange={(v) => selfId && send({ t: 'setDevice', deviceId: selfId, offsetMs: v })}
                      />
                    )}
                    <Typography variant="caption" color="text.secondary">
                      Muted phones stop receiving audio, which also saves their data.
                    </Typography>
                  </Stack>
                </CardContent>
              </Card>
            </Box>

            <Card>
              <CardContent>
                <SectionTitle icon={<PeopleIcon color="primary" />} title={`Devices (${listeners.filter((d) => d.status !== 'offline').length})`} />
                <DeviceList
                  devices={s.devices}
                  selfId={selfId}
                  onMute={(id, muted) => send({ t: 'mute', deviceId: id, muted })}
                  onKick={(id) => send({ t: 'kick', deviceId: id })}
                  onApprove={(id, allow) => send({ t: 'approve', deviceId: id, allow })}
                  onConfig={(id, patch) => send({ t: 'setDevice', deviceId: id, ...patch })}
                  onTransfer={(id) => setTransferTo(id)}
                />
              </CardContent>
            </Card>

            <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', xl: '3fr 2fr' }, alignItems: 'start' }}>
              <Card>
                <CardContent>
                  <SectionTitle icon={<MovieIcon color="primary" />} title="Movie screen" />
                  <MovieScreen track={videoTrack} delayMs={delay} />
                </CardContent>
              </Card>
              <Card>
                <CardContent>
                  <SectionTitle icon={<MicIcon color="primary" />} title="Auto-calibrate" />
                  {selfId && <CalibrationCard client={client} devices={s.devices} selfId={selfId} />}
                </CardContent>
              </Card>
            </Box>

            <Card>
              <CardContent>
                <SectionTitle icon={<TuneIcon color="primary" />} title="Diagnostics" />
                <Typography variant="body2" color="text.secondary" component="div">
                  Clock: {s.clockReady ? 'synced' : 'syncing…'} · RTT {s.rttMs} ms · This laptop {s.playState} · buffer {Math.round(s.bufferMs)} ms · jumps{' '}
                  {s.jumps}
                  {stats ? ` · capture re-alignments ${stats.realignments}` : ''}
                </Typography>
              </CardContent>
            </Card>
          </Stack>
        </Box>
      </Container>

      <Dialog open={confirmEnd} onClose={() => setConfirmEnd(false)}>
        <DialogTitle>End this room?</DialogTitle>
        <DialogContent>
          <DialogContentText>Everyone will be disconnected and the code stops working.</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmEnd(false)}>Cancel</Button>
          <Button
            color="error"
            onClick={() => {
              streamer.current?.stop();
              send({ t: 'endRoom' });
              clearAdminKey(code);
              router.push('/');
            }}
          >
            End room
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!transferTo} onClose={() => setTransferTo(null)}>
        <DialogTitle>Make this device the host?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Hosting passes to {s.devices.find((d) => d.id === transferTo)?.name}. Your laptop becomes a normal listener and sharing stops.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTransferTo(null)}>Cancel</Button>
          <Button
            onClick={() => {
              if (transferTo) {
                stopStream();
                send({ t: 'transfer', deviceId: transferTo });
              }
              setTransferTo(null);
            }}
          >
            Transfer
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
