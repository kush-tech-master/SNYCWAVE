import type { Metadata } from 'next';
import { HostConsole } from '@/components/HostConsole';

export const metadata: Metadata = { title: 'Host console' };

export default async function HostPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <HostConsole code={code.toUpperCase()} />;
}
