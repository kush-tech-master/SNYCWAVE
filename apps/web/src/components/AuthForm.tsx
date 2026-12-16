'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Container from '@mui/material/Container';
import Link from 'next/link';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Stack } from './ui';
import { Logo } from './common';
import { useAuth } from '@/lib/auth';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const auth = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const register = mode === 'register';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (register) await auth.register(email, password, name);
      else await auth.login(email, password);
      router.push('/account');
    } catch (err) {
      setError(err instanceof Error && err.message !== 'Failed to fetch' ? err.message : 'Could not reach the SyncWave server.');
      setBusy(false);
    }
  };

  return (
    <Container maxWidth="xs" sx={{ py: 6 }}>
      <Stack spacing={3}>
        <Logo />
        <Card>
          <CardContent sx={{ p: 3 }}>
            <form onSubmit={submit}>
              <Stack spacing={2}>
                <Typography variant="h5">{register ? 'Create your account' : 'Sign in'}</Typography>
                {auth.enabled === false && <Alert severity="info">Accounts are not enabled on this server. Rooms still work without one.</Alert>}
                {register && <TextField label="Your name" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" slotProps={{ htmlInput: { maxLength: 40 } }} />}
                <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
                <TextField
                  label="Password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete={register ? 'new-password' : 'current-password'}
                  helperText={register ? 'At least 8 characters.' : undefined}
                  slotProps={{ htmlInput: { minLength: register ? 8 : undefined } }}
                />
                {error && <Alert severity="error">{error}</Alert>}
                <Button type="submit" variant="contained" size="large" disabled={busy || auth.enabled === false}>
                  {register ? 'Create account' : 'Sign in'}
                </Button>
                <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center' }}>
                  {register ? (
                    <>
                      Already have an account? <Link href="/login">Sign in</Link>
                    </>
                  ) : (
                    <>
                      New here? <Link href="/register">Create an account</Link>
                    </>
                  )}
                </Typography>
              </Stack>
            </form>
          </CardContent>
        </Card>
      </Stack>
    </Container>
  );
}
