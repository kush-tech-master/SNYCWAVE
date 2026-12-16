'use client';
import { useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import { Stack } from './ui';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import IosShareIcon from '@mui/icons-material/IosShare';
import { QRCodeSVG } from 'qrcode.react';
import { useServerUrls } from '@/lib/config';

const isLocal = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

export function ShareCard({ code, listeners }: { code: string; listeners: number }) {
  const urls = useServerUrls();
  const [origin, setOrigin] = useState('');
  const [lan, setLan] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    if (isLocal(window.location.hostname)) {
      // local mode: phones can't reach "localhost", so offer this machine's LAN addresses
      fetch(`${urls.http}/api/lan`)
        .then((r) => (r.ok ? r.json() : { ips: [] }))
        .then((j: { ips: string[] }) => {
          if (j.ips?.length) {
            setLan(j.ips);
            setOrigin(`${window.location.protocol}//${j.ips[0]}${window.location.port ? `:${window.location.port}` : ''}`);
          }
        })
        .catch(() => undefined);
    }
  }, [urls.http]);

  const link = useMemo(() => (origin ? `${origin}/room/${code}` : ''), [origin, code]);
  const copy = async () => {
    await navigator.clipboard?.writeText(link).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Stack spacing={2} alignItems="center" textAlign="center">
      <Box>
        <Typography variant="caption" color="text.secondary">
          ROOM CODE
        </Typography>
        <Typography sx={{ fontSize: { xs: 46, sm: 56 }, fontWeight: 900, letterSpacing: '0.18em', lineHeight: 1.1, pl: '0.18em' }}>{code}</Typography>
      </Box>
      <Box sx={{ p: 1.5, bgcolor: '#fff', borderRadius: 2, lineHeight: 0 }}>{link ? <QRCodeSVG value={link} size={176} /> : <Box sx={{ width: 176, height: 176 }} />}</Box>
      <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
        {link.replace(/^https?:\/\//, '')}
      </Typography>
      {lan.length > 1 && (
        <Select
          size="small"
          value={origin}
          onChange={(e) => setOrigin(e.target.value)}
          sx={{ maxWidth: '100%' }}
        >
          {lan.map((ip) => {
            const o = `${window.location.protocol}//${ip}${window.location.port ? `:${window.location.port}` : ''}`;
            return (
              <MenuItem key={ip} value={o}>
                {ip}
              </MenuItem>
            );
          })}
        </Select>
      )}
      <Stack direction="row" spacing={1}>
        <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={copy}>
          {copied ? 'Copied!' : 'Copy link'}
        </Button>
        {typeof navigator !== 'undefined' && 'share' in navigator && (
          <Button size="small" variant="outlined" startIcon={<IosShareIcon />} onClick={() => navigator.share({ title: 'Join my SyncWave room', url: link }).catch(() => undefined)}>
            Share
          </Button>
        )}
      </Stack>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {listeners} {listeners === 1 ? 'device' : 'devices'} connected
      </Typography>
    </Stack>
  );
}
