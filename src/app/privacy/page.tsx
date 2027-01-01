import type { Metadata } from 'next';
import Link from 'next/link';

const isWriterMode = process.env.NEXT_PUBLIC_APP_MODE === 'writer';
const appName = isWriterMode ? 'Solis' : 'Lunaris';

export const metadata: Metadata = {
  title: `Privacy Policy — ${appName} | Lunaris & Solis`,
  description: `Local-first, Pure BYOK privacy policy for ${appName} (Lunaris & Solis). Zero hosted user accounts, zero tracking, zero ads.`,
};

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-[var(--bg-primary)] text-[var(--text-normal)] px-5 py-10 sm:py-14">
      <div className="max-w-2xl mx-auto space-y-8">
        <header className="space-y-2 pb-6 border-b border-[var(--border-subtle)]">
          <div className="text-xs font-mono uppercase tracking-widest text-[var(--accent)]">
            Lunaris ☾ &amp; Solis ☀ · Privacy Policy
          </div>
          <h1 className="text-3xl font-serif font-bold tracking-tight">
            {appName} Privacy Policy
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Effective Date: December 31, 2026 · Local-First &amp; Pure BYOK
          </p>
        </header>

        <section className="space-y-3 text-sm leading-relaxed text-[var(--text-muted)]">
          <h2 className="text-base font-semibold text-[var(--text-normal)]">
            1. Zero Hosted Accounts &amp; Zero Data Collection
          </h2>
          <p>
            <strong className="text-[var(--text-normal)]">Lunaris</strong> and{' '}
            <strong className="text-[var(--text-normal)]">Solis</strong> do not require or create
            hosted user accounts, do not run analytics or advertising trackers, and do not store your
            books, highlights, Brain Vault notes, drafts, or credentials on any developer-operated
            database.
          </p>
          <p>
            All reading libraries, Markdown notes, writing drafts, habit logs, RSS caches, and offline
            audio stay locally inside your browser or installed app&apos;s IndexedDB and localStorage
            on your device.
          </p>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-[var(--text-muted)]">
          <h2 className="text-base font-semibold text-[var(--text-normal)]">
            2. Optional User-Configured Services (Pure BYOK)
          </h2>
          <ul className="list-disc pl-5 space-y-2">
            <li>
              <strong className="text-[var(--text-normal)]">Encrypted Turso Sync (Optional):</strong>{' '}
              If you configure your own Turso database URL, token, and passphrase in Settings, your
              device encrypts data client-side using AES-256-GCM before communicating directly with
              your personal Turso instance.
            </li>
            <li>
              <strong className="text-[var(--text-normal)]">Google Gemini AI (Optional):</strong>{' '}
              AI features (summaries, Podcast Studio, transcription, and Talk It Out live voice) are
              inactive unless you enter your own Google Gemini API key in Settings. Requests are
              forwarded ephemerally without server-side retention (<code>store: false</code>).
            </li>
            <li>
              <strong className="text-[var(--text-normal)]">RSS Feeds &amp; Book Cover Lookup (Optional):</strong>{' '}
              Fetching an RSS feed or opting into cover metadata enrichment sends only the requested
              feed URL or book title/author to the respective public publisher, Open Library, or
              iTunes Search API.
            </li>
          </ul>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-[var(--text-muted)]">
          <h2 className="text-base font-semibold text-[var(--text-normal)]">
            3. Device Permissions
          </h2>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong className="text-[var(--text-normal)]">Camera (Optional):</strong> Used solely on
              device when you choose to scan an encrypted cross-device QR pairing code.
            </li>
            <li>
              <strong className="text-[var(--text-normal)]">Microphone (Optional, Solis):</strong>{' '}
              Used solely during interactive <em>Talk It Out</em> voice sessions when explicitly
              started by you.
            </li>
            <li>
              <strong className="text-[var(--text-normal)]">Notifications (Optional):</strong> Local
              browser/PWA reminders only — no remote push tracking servers.
            </li>
          </ul>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-[var(--text-muted)]">
          <h2 className="text-base font-semibold text-[var(--text-normal)]">
            4. Deleting Your Data
          </h2>
          <p>
            Because all data lives locally on your device, you can permanently delete all books,
            notes, drafts, and saved keys at any time via{' '}
            <strong className="text-[var(--text-normal)]">Settings → Clear All Local Data</strong>{' '}
            or by clearing site storage / uninstalling the app.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed text-[var(--text-muted)]">
          <h2 className="text-base font-semibold text-[var(--text-normal)]">5. Contact</h2>
          <p>
            Maintained by Anderson Torres. Security or privacy questions can be reported via{' '}
            <a
              href="https://github.com/And3rsonTorres/lunaris-solis/blob/main/SECURITY.md"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent)] underline underline-offset-2"
            >
              github.com/And3rsonTorres/lunaris-solis
            </a>
            .
          </p>
        </section>

        <footer className="pt-6 border-t border-[var(--border-subtle)] flex items-center justify-between text-xs text-[var(--text-faint)]">
          <Link
            href="/"
            className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-normal)] hover:border-[var(--accent)] transition-colors"
          >
            ← Back to {appName}
          </Link>
          <span>Lunaris &amp; Solis · MIT License</span>
        </footer>
      </div>
    </main>
  );
}
