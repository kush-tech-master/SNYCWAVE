'use client';
import type { ComponentProps } from 'react';
import MuiStack from '@mui/material/Stack';
import type { SxProps, Theme } from '@mui/material/styles';

type Align = 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline' | 'start' | 'end';
type Resp<T> = T | { [bp: string]: T };

type StackProps = Omit<ComponentProps<typeof MuiStack>, 'sx'> & {
  alignItems?: Resp<Align>;
  justifyContent?: Resp<string>;
  flexWrap?: Resp<string>;
  textAlign?: Resp<string>;
  color?: string;
  sx?: SxProps<Theme>;
};

/** MUI v9 dropped system props on Stack; keep the ergonomic API via sx. */
export function Stack({ alignItems, justifyContent, flexWrap, textAlign, color, sx, ...rest }: StackProps) {
  const base: Record<string, unknown> = {};
  if (alignItems !== undefined) base.alignItems = alignItems;
  if (justifyContent !== undefined) base.justifyContent = justifyContent;
  if (flexWrap !== undefined) base.flexWrap = flexWrap;
  if (textAlign !== undefined) base.textAlign = textAlign;
  if (color !== undefined) base.color = color;
  const merged = (Array.isArray(sx) ? [base, ...sx] : [base, sx]) as SxProps<Theme>;
  return <MuiStack {...(rest as ComponentProps<typeof MuiStack>)} sx={merged} />;
}
