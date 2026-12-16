import type { Metadata } from 'next';
import { AccountView } from '@/components/AccountView';

export const metadata: Metadata = { title: 'My rooms' };
export default function Account() {
  return <AccountView />;
}
