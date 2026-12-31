import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

const isWriterMode = process.env.NEXT_PUBLIC_APP_MODE === "writer";

const LUNARIS_ORIGIN = "https://lunaris-reader.vercel.app";
const SOLIS_ORIGIN = "https://solis-writer.vercel.app";

export const metadata: Metadata = isWriterMode
  ? {
      metadataBase: new URL(SOLIS_ORIGIN),
      title: "Solis ☀ — Sunlit Writing Studio | Lunaris & Solis Day/Night Loop",
      description:
        "Write in the morning, read at night—or read at night, write in the morning. Solis is a calm, sunlit local-first writing studio paired with Lunaris, featuring focus sprints, [[wikilinks]], RSS feeds, Audio Reflections, and zero-knowledge encrypted sync.",
      applicationName: "Solis",
      manifest: "/writer-manifest.webmanifest",
      openGraph: {
        type: "website",
        url: SOLIS_ORIGIN,
        siteName: "Solis · Lunaris & Solis",
        title: "Solis ☀ — Clear Writing & Reflection (Paired with Lunaris ☾)",
        description:
          "A calm bidirectional reading-and-writing rhythm: capture highlights in Lunaris, reflect in Solis with focus sprints, open Markdown notes, Audio Reflections, and E2EE sync.",
        images: [
          {
            url: "/og-solis.png",
            width: 1200,
            height: 630,
            type: "image/png",
            alt: "Solis — Sunlit Writing Studio paired with Lunaris",
          },
        ],
      },
      twitter: {
        card: "summary_large_image",
        title: "Solis ☀ — Sunlit Writing Studio",
        description:
          "Read at night, write in the morning (or reverse). Local-first writing studio with Live Voice Talk It Out, Podcast Studio & E2EE sync.",
        images: ["/og-solis.png"],
      },
      appleWebApp: {
        capable: true,
        statusBarStyle: "default",
        title: "Solis",
      },
    }
  : {
      metadataBase: new URL(LUNARIS_ORIGIN),
      title: "Lunaris ☾ — Quiet Night Reader & Brain Vault | Lunaris & Solis",
      description:
        "Read at night, write in the morning—or write in the morning, read at night. Lunaris is a calm, local-first EPUB, PDF, Audiobook, Comic & RSS Podcast reader with a flat, search-first Brain Vault paired with Solis Writer.",
      applicationName: "Lunaris",
      manifest: "/manifest.webmanifest",
      openGraph: {
        type: "website",
        url: LUNARIS_ORIGIN,
        siteName: "Lunaris · Lunaris & Solis",
        title: "Lunaris ☾ — Quiet Reading, Capture & Brain Vault (Paired with Solis ☀)",
        description:
          "A calm bidirectional reading-and-writing rhythm: EPUB, PDF, Audiobooks, RSS Podcasts, and a search-first Brain Vault with open Markdown [[links]] and E2EE sync.",
        images: [
          {
            url: "/og-lunaris.png",
            width: 1200,
            height: 630,
            type: "image/png",
            alt: "Lunaris — Quiet Night Reader & Brain Vault paired with Solis",
          },
        ],
      },
      twitter: {
        card: "summary_large_image",
        title: "Lunaris ☾ — Quiet Night Reader & Brain Vault",
        description:
          "Read at night, write in the morning (or reverse). Local-first multi-format reader, RSS Podcasts & Brain Vault paired with Solis.",
        images: ["/og-lunaris.png"],
      },
      appleWebApp: {
        capable: true,
        statusBarStyle: "black-translucent",
        title: "Lunaris",
      },
    };

export const viewport: Viewport = {
  themeColor: isWriterMode ? "#fcfaf4" : "#111119",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  colorScheme: isWriterMode ? "light dark" : "dark light"
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const iconHref = isWriterMode ? "/icons/solis-icon.svg" : "/icons/lunaris-icon.svg";
  const iconPngHref = isWriterMode ? "/icons/solis-icon-192.png" : "/icons/lunaris-icon-192.png";
  const appleTouchHref = isWriterMode ? "/icons/solis-apple-touch.png" : "/icons/lunaris-apple-touch.png";
  const defaultTheme = isWriterMode ? "solis-light" : "lunaris-dark";
  const defaultScheme = isWriterMode ? "light" : "dark";
  const themeKey = isWriterMode ? "solis-theme" : "lunaris-theme";

  return (
    <html
      lang="en"
      data-theme={defaultTheme}
      data-default-scheme={defaultScheme}
      data-theme-key={themeKey}
      suppressHydrationWarning
    >
      <head>
        <meta name="color-scheme" content="light dark" />
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/boot-init.js" nonce={nonce} />
        <link rel="icon" href={iconHref} type="image/svg+xml" />
        <link rel="icon" href={iconPngHref} type="image/png" sizes="192x192" />
        <link rel="apple-touch-icon" href={appleTouchHref} sizes="180x180" />
      </head>
      <body className="antialiased bg-[var(--bg-primary)] text-[var(--text-normal)] h-[100dvh] w-[100dvw] overflow-hidden flex flex-col">
        {children}
      </body>
    </html>
  );
}
