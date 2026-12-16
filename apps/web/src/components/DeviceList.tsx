'use client';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import { Stack } from './ui';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import LaptopIcon from '@mui/icons-material/Laptop';
import PersonRemoveIcon from '@mui/icons-material/PersonRemove';
import PhoneIphoneIcon from '@mui/icons-material/PhoneIphone';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import type { ChannelMode, DeviceInfo } from '@syncwave/shared';
import { NudgeSlider } from './NudgeSlider';
import { QualityChip } from './common';

interface Props {
  devices: DeviceInfo[];
  selfId: string | undefined;
  onMute: (id: string, muted: boolean) => void;
  onKick: (id: string) => void;
  onApprove: (id: string, allow: boolean) => void;
  onConfig: (id: string, patch: { volume?: number; offsetMs?: number; channel?: ChannelMode }) => void;
  onTransfer: (id: string) => void;
}

const stateLabel = (d: DeviceInfo) =>
  d.status === 'offline' ? 'Offline' : d.status === 'pending' ? 'Waiting' : d.playState === 'playing' ? 'Playing' : d.playState === 'buffering' ? 'Buffering' : 'Idle';

export function DeviceList({ devices, selfId, onMute, onKick, onApprove, onConfig, onTransfer }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  if (devices.length === 0) {
    return (
      <Typography color="text.secondary" variant="body2">
        No devices yet. Share the code, QR or link.
      </Typography>
    );
  }
  return (
    <Stack divider={<Box sx={{ borderBottom: 1, borderColor: 'divider' }} />}>
      {devices.map((d) => {
        const isSelf = d.id === selfId;
        const offline = d.status === 'offline';
        return (
          <Box key={d.id} data-testid={`device-${d.name}`} sx={{ py: 1.25, opacity: offline ? 0.55 : 1 }}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              {d.role === 'admin' ? <LaptopIcon color="primary" /> : <PhoneIphoneIcon color="action" />}
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body1" component="div" noWrap sx={{ fontWeight: 650 }}>
                  {d.name}
                  {isSelf && <Chip size="small" label="this laptop" sx={{ ml: 1, height: 20 }} />}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {stateLabel(d)}
                  {d.status === 'online' && d.rttMs !== null && d.role !== 'admin' && ` · ${d.rttMs} ms`}
                  {d.status === 'online' && d.syncErrMs !== null && d.playState === 'playing' && ` · sync ${d.syncErrMs > 0 ? '+' : ''}${d.syncErrMs} ms`}
                  {d.offsetMs !== 0 && ` · timing ${d.offsetMs > 0 ? '+' : ''}${d.offsetMs} ms`}
                </Typography>
              </Box>
              {d.status === 'pending' ? (
                <Stack direction="row" spacing={0.5}>
                  <Button size="small" variant="contained" color="success" startIcon={<CheckIcon />} onClick={() => onApprove(d.id, true)}>
                    Allow
                  </Button>
                  <Button size="small" color="error" startIcon={<CloseIcon />} onClick={() => onApprove(d.id, false)}>
                    Deny
                  </Button>
                </Stack>
              ) : (
                <>
                  {!offline && <QualityChip quality={d.quality} />}
                  <Tooltip title={d.muted ? 'Unmute' : 'Mute'}>
                    <span>
                      <IconButton aria-label={d.muted ? `Unmute ${d.name}` : `Mute ${d.name}`} color={d.muted ? 'error' : 'default'} onClick={() => onMute(d.id, !d.muted)} disabled={offline && !isSelf}>
                        {d.muted ? <VolumeOffIcon /> : <VolumeUpIcon />}
                      </IconButton>
                    </span>
                  </Tooltip>
                  <IconButton aria-label={`Settings for ${d.name}`} onClick={() => setOpen(open === d.id ? null : d.id)} sx={{ transform: open === d.id ? 'rotate(180deg)' : 'none' }}>
                    <ExpandMoreIcon />
                  </IconButton>
                </>
              )}
            </Stack>
            <Collapse in={open === d.id} unmountOnExit>
              <Stack spacing={2} sx={{ pt: 2, pl: { xs: 0, sm: 4.5 } }}>
                <NudgeSlider
                  label="Timing"
                  hint="Shift this device earlier (−) or later (+) to cancel echo."
                  value={d.offsetMs}
                  onChange={(v) => onConfig(d.id, { offsetMs: v })}
                />
                {d.role !== 'admin' && (
                  <>
                    <Box>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        Volume · {Math.round(d.volume * 100)}%
                      </Typography>
                      <Slider size="small" min={0} max={100} value={Math.round(d.volume * 100)} onChange={(_, v) => onConfig(d.id, { volume: (v as number) / 100 })} />
                    </Box>
                    <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
                      <Box>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          Speaker role
                        </Typography>
                        <Select size="small" value={d.channel} onChange={(e) => onConfig(d.id, { channel: e.target.value as ChannelMode })} sx={{ minWidth: 150 }}>
                          <MenuItem value="stereo">Stereo</MenuItem>
                          <MenuItem value="left">Left channel</MenuItem>
                          <MenuItem value="right">Right channel</MenuItem>
                          <MenuItem value="mono">Mono mix</MenuItem>
                        </Select>
                      </Box>
                      <Box sx={{ flex: 1 }} />
                      {d.status === 'online' && (
                        <Button size="small" startIcon={<SwapHorizIcon />} onClick={() => onTransfer(d.id)}>
                          Make host
                        </Button>
                      )}
                      <Button size="small" color="error" startIcon={<PersonRemoveIcon />} onClick={() => onKick(d.id)}>
                        Remove
                      </Button>
                    </Stack>
                  </>
                )}
              </Stack>
            </Collapse>
          </Box>
        );
      })}
    </Stack>
  );
}
