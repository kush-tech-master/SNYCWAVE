'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Container from '@mui/material/Container';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import DeleteIcon from '@mui/icons-material/Delete';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { Stack } from './ui';
import { Logo } from './common';
import { useAuth } from '@/lib/auth';
import { getDeviceId, saveAdminKey } from '@/lib/identity';

interface SavedRoom {
  id: string;
  name: string;
  code: string;
  hasPin: boolean;
  delayMs: number;
  requireApproval: boolean;
  lastUsedAt: string | null;
}

export function AccountView() {
  const router = useRouter();
  const auth = useAuth();
  const [rooms, setRooms] = useState<SavedRoom[]>([]);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [approval, setApproval] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setRooms((await auth.api<{ rooms: SavedRoom[] }>('/api/saved-rooms')).rooms);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load rooms');
    }
  }, [auth]);

  useEffect(() => {
    if (auth.loading) return;
    if (!auth.user) router.replace('/login');
    else void load();
  }, [auth.loading, auth.user, router, load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy('');
    }
  };

  const create = () =>
    run('create', async () => {
      if (pin && !/^\d{4,8}$/.test(pin)) throw new Error('PIN must be 4–8 digits.');
      await auth.api('/api/saved-rooms', { body: { name, ...(pin ? { pin } : {}), ...(approval ? { requireApproval: true } : {}) } });
      setName('');
      setPin('');
      await load();
    });

  const open = (r: SavedRoom) =>
    run(r.id, async () => {
      getDeviceId('admin');
      const res = await auth.api<{ code: string; adminKey: string }>(`/api/saved-rooms/${r.id}/open`, { body: {} });
      saveAdminKey(res.code, res.adminKey);
      router.push(`/host/${res.code}`);
    });

  const remove = (r: SavedRoom) =>
    run(r.id, async () => {
      if (!window.confirm(`Delete “${r.name}”? Its code ${r.code} will be released.`)) return;
      await auth.api(`/api/saved-rooms/${r.id}`, { method: 'DELETE' });
      await load();
    });

  const exportData = () =>
    run('export', async () => {
      const data = await auth.api<unknown>('/api/me/export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'syncwave-data.json';
      a.click();
      URL.revokeObjectURL(url);
    });

  const deleteAccount = () =>
    run('delete', async () => {
      if (!window.confirm('Delete your account, all saved rooms and sessions? This cannot be undone.')) return;
      await auth.api('/api/me', { method: 'DELETE' });
      auth.clear();
      router.push('/');
    });

  if (auth.loading || !auth.user) return null;

  return (
    <Container maxWidth="md" sx={{ py: { xs: 3, md: 6 } }}>
      <Stack spacing={3}>
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Logo />
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="body2" color="text.secondary">
              {auth.user.displayName}
            </Typography>
            <Button
              size="small"
              color="inherit"
              onClick={async () => {
                await auth.logout();
                router.push('/');
              }}
            >
              Sign out
            </Button>
          </Stack>
        </Stack>

        {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}

        <Card>
          <CardContent sx={{ p: 3 }}>
            <Stack spacing={2}>
              <Typography variant="h5">Saved rooms</Typography>
              <Typography variant="body2" color="text.secondary">
                A saved room keeps the same 5-character code, PIN and settings every time you start it, so people can bookmark it.
              </Typography>
              {rooms.length === 0 && <Typography color="text.secondary">No saved rooms yet.</Typography>}
              {rooms.map((r) => (
                <Stack key={r.id} direction="row" alignItems="center" spacing={1.5} data-testid={`saved-${r.code}`}>
                  <Stack sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 700 }} noWrap>
                      {r.name}
                    </Typography>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Chip size="small" label={r.code} sx={{ fontWeight: 800, letterSpacing: '0.15em' }} />
                      {r.hasPin && <Chip size="small" variant="outlined" label="PIN" />}
                      {r.requireApproval && <Chip size="small" variant="outlined" label="Approval" />}
                    </Stack>
                  </Stack>
                  <Button variant="contained" startIcon={<PlayArrowIcon />} disabled={busy === r.id} onClick={() => void open(r)}>
                    Start
                  </Button>
                  <IconButton aria-label={`Delete ${r.name}`} disabled={busy === r.id} onClick={() => void remove(r)}>
                    <DeleteIcon />
                  </IconButton>
                </Stack>
              ))}
              <Divider />
              <Typography variant="subtitle2">New saved room</Typography>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} sx={{ flex: 2 }} slotProps={{ htmlInput: { maxLength: 60 } }} />
                <TextField label="PIN (optional)" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} sx={{ flex: 1 }} />
              </Stack>
              <FormControlLabel control={<Switch checked={approval} onChange={(e) => setApproval(e.target.checked)} />} label="Approve each new device" />
              <Button variant="outlined" disabled={!name.trim() || busy === 'create'} onClick={() => void create()}>
                Save room
              </Button>
            </Stack>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ p: 3 }}>
            <Stack spacing={1.5}>
              <Typography variant="h6">Your data</Typography>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                <Button variant="outlined" onClick={() => void exportData()} disabled={busy === 'export'}>
                  Download my data
                </Button>
                <Button variant="outlined" color="error" onClick={() => void deleteAccount()} disabled={busy === 'delete'}>
                  Delete account
                </Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      </Stack>
    </Container>
  );
}
