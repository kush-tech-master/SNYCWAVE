'use client';
import { useSyncExternalStore, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Link from 'next/link';
import Typography from '@mui/material/Typography';
import { Stack } from './ui';
import type { Quality } from '@syncwave/shared';
import type { ClientState, RoomClient } from '@/lib/room-client';

export function useClientState(client: RoomClient | null): ClientState | null {
  return useSyncExternalStore(
    (cb) => (client ? client.subscribe(cb) : () => undefined),
    () => (client ? client.getSnapshot() : null),
    () => null,
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <Link href="/" style={{ textDecoration: 'none', color: 'inherit' }}>
      <Stack direction="row" alignItems="center" spacing={1}>
        <img src="/icon.svg" alt="" width={size} height={size} />
        <Typography variant="h6" sx={{ fontWeight: 800, letterSpacing: '-0.02em' }}>
          SyncWave
        </Typography>
      </Stack>
    </Link>
  );
}

const QUALITY: Record<Quality, { label: string; color: 'success' | 'warning' | 'error' | 'default' }> = {
  good: { label: 'Good', color: 'success' },
  fair: { label: 'Fair', color: 'warning' },
  poor: { label: 'Poor', color: 'error' },
  unknown: { label: '—', color: 'default' },
};

export function QualityChip({ quality }: { quality: Quality }) {
  const q = QUALITY[quality];
  return <Chip size="small" label={q.label} color={q.color} variant={quality === 'unknown' ? 'outlined' : 'filled'} />;
}

export function Bars({ active, size = 40, color = '#8b7bff' }: { active: boolean; size?: number; color?: string }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: `${size / 12}px`, height: size }}>
      {[0.6, 1, 0.75, 0.9, 0.5, 0.85, 0.65].map((h, i) => (
        <Box
          key={i}
          sx={{
            width: size / 9,
            height: `${h * 100}%`,
            borderRadius: 99,
            bgcolor: active ? color : 'action.disabled',
            transformOrigin: 'center',
            animation: active ? `swBar ${0.8 + (i % 4) * 0.15}s ease-in-out ${i * 0.07}s infinite` : 'none',
            transform: active ? undefined : 'scaleY(0.3)',
          }}
        />
      ))}
    </Box>
  );
}

export function SectionTitle({ icon, title, action }: { icon?: ReactNode; title: string; action?: ReactNode }) {
  return (
    <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
      {icon}
      <Typography variant="h6" sx={{ flex: 1 }}>
        {title}
      </Typography>
      {action}
    </Stack>
  );
}

export function connLabel(s: ClientState): { label: string; color: 'success' | 'warning' | 'error' | 'default' } {
  if (s.fatal) return { label: 'Disconnected', color: 'error' };
  if (s.conn === 'reconnecting') return { label: 'Reconnecting…', color: 'warning' };
  if (s.conn === 'connecting') return { label: 'Connecting…', color: 'warning' };
  if (s.pending) return { label: 'Waiting for approval', color: 'warning' };
  if (s.joined) return { label: 'Connected', color: 'success' };
  return { label: 'Joining…', color: 'default' };
}
