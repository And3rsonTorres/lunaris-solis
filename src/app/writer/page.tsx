import type { Metadata } from 'next';
import { StandaloneWriterApp } from '@/components/writing/StandaloneWriterApp';

export const metadata: Metadata = {
  title: 'Solis ☀ — Sunlit Writing Studio | Lunaris & Solis Day/Night Loop',
  description:
    'Write in the morning, read at night—or read at night, write in the morning. Calm, sunlit local-first writing studio paired with Lunaris.',
  openGraph: {
    type: 'website',
    title: 'Solis ☀ — Clear Writing & Reflection (Paired with Lunaris ☾)',
    description:
      'Focus sprints, Brain Vault citations, Talk It Out live voice, Audio Reflections, and zero-knowledge encrypted sync.',
    images: [{ url: '/og-solis.png', width: 1200, height: 630, type: 'image/png', alt: 'Solis — Sunlit Writing Studio paired with Lunaris' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Solis ☀ — Sunlit Writing Studio',
    description: 'Read at night, write in the morning (or reverse). Paired with Lunaris ☾.',
    images: ['/og-solis.png'],
  },
};

export default function WriterPage() {
  return <StandaloneWriterApp />;
}
