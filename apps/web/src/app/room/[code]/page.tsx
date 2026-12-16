import type { Metadata } from 'next';
import { ListenerView } from '@/components/ListenerView';

export const metadata: Metadata = { title: 'Join room' };

export default async function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <ListenerView code={code.toUpperCase()} />;
}
