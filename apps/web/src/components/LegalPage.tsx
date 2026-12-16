import type { ReactNode } from 'react';
import Container from '@mui/material/Container';
import { Stack } from './ui';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import { Logo } from './common';

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <Container maxWidth="md" sx={{ py: 4 }}>
      <Stack spacing={3}>
        <Logo />
        <Typography variant="h3" component="h1">
          {title}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          Last updated {updated}
        </Typography>
        <Stack spacing={2} sx={{ '& h2': { mt: 2 }, '& p, & li': { color: 'text.secondary', lineHeight: 1.7 } }}>{children}</Stack>
        <Button href="/" sx={{ alignSelf: 'flex-start' }}>
          ← Back home
        </Button>
      </Stack>
    </Container>
  );
}
